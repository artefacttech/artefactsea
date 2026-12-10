package architecture;

import static com.tngtech.archunit.lang.syntax.ArchRuleDefinition.classes;
import static com.tngtech.archunit.lang.syntax.ArchRuleDefinition.noClasses;
import static com.tngtech.archunit.library.Architectures.layeredArchitecture;

import com.tngtech.archunit.core.domain.JavaClasses;
import com.tngtech.archunit.core.importer.ClassFileImporter;
import com.tngtech.archunit.core.importer.ImportOption;
import com.tngtech.archunit.lang.ArchRule;
import org.junit.jupiter.api.Test;

/** The boundary rules of the four rings. make lint runs these tests. */
class ArchitectureTest {
    private static final JavaClasses CLASSES = new ClassFileImporter()
            .withImportOption(ImportOption.Predefined.DO_NOT_INCLUDE_TESTS)
            .importPackages("modules", "shared", "entrypoints", "generated");

    @Test
    void ringsPointInward() {
        ArchRule rule = layeredArchitecture()
                .consideringOnlyDependenciesInLayers()
                .layer("Domain").definedBy("modules..domain..")
                .layer("Application").definedBy("modules..application..")
                .layer("Adapters").definedBy("modules..infrastructure..", "modules..interface..")
                .layer("Entrypoints").definedBy("entrypoints..")
                .whereLayer("Entrypoints").mayNotBeAccessedByAnyLayer()
                .whereLayer("Adapters").mayOnlyBeAccessedByLayers("Entrypoints")
                .whereLayer("Application").mayOnlyBeAccessedByLayers("Adapters", "Entrypoints")
                .whereLayer("Domain").mayOnlyBeAccessedByLayers("Application", "Adapters", "Entrypoints");
        rule.check(CLASSES);
    }

    @Test
    void domainAndApplicationImportNoSharedCode() {
        ArchRule rule = noClasses().that().resideInAnyPackage("modules..domain..", "modules..application..")
                .should().dependOnClassesThat().resideInAnyPackage("shared..", "entrypoints..", "generated..");
        rule.check(CLASSES);
    }

    @Test
    void onlyEntrypointsImportSharedAdapters() {
        ArchRule rule = classes().that().resideInAPackage("shared.adapters..")
                .should().onlyBeAccessed().byAnyPackage("shared.adapters..", "entrypoints..");
        rule.check(CLASSES);
    }
}
